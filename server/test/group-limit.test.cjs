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
const argon2 = require("argon2");
const sqlite = require("sqlite3");

const root = path.resolve(__dirname, "..");

async function availablePort() {
    const reservation = net.createServer();
    reservation.listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const { port } = reservation.address();
    await new Promise((resolve) => reservation.close(resolve));
    return port;
}

async function startFixture(t, prepare) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omexi-group-limit-"));
    const source = path.join(directory, "src");
    let child;
    t.after(async () => {
        if (child && child.exitCode === null && child.signalCode === null) {
            const exited = once(child, "exit");
            child.kill();
            await exited;
        }
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    });

    await fs.cp(path.join(root, "src"), source, {
        recursive: true,
        filter: (entry) => entry === path.join(root, "src") || (entry.endsWith(".js") && !entry.includes(".bak."))
    });
    if (prepare) await prepare(directory);
    const port = await availablePort();
    child = spawn(process.execPath, [path.join(source, "index.js")], {
        cwd: directory,
        env: {
            ...process.env,
            PORT: String(port),
            NODE_ENV: "test",
            NODE_PATH: path.join(root, "node_modules"),
            SESSION_SECRET: randomBytes(32).toString("hex")
        },
        windowsHide: true
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    for (let attempt = 0; attempt < 150; attempt += 1) {
        if (output.includes(`Omexi server running on http://localhost:${port}`)) {
            return { directory, request: fixtureRequester(port) };
        }
        if (child.exitCode !== null || child.signalCode !== null) break;
        await delay(50);
    }
    assert.fail(`Fixture server failed to start: ${output}`);
}

function fixtureRequester(port) {
    return async (endpoint, { data, cookie, method = data ? "POST" : "GET" } = {}) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/${endpoint}`, {
            method,
            headers: { ...(data && { "Content-Type": "application/json" }), ...(cookie && { Cookie: cookie }) },
            body: data && JSON.stringify(data),
            signal: AbortSignal.timeout(12000)
        });
        return {
            status: response.status,
            body: await response.json(),
            cookie: response.headers.get("set-cookie")?.split(";")[0]
        };
    };
}

async function readGroupCounts(directory) {
    const db = new sqlite.Database(path.join(directory, "omexi.db"), sqlite.OPEN_READONLY);
    try {
        return await new Promise((resolve, reject) => db.get(`
            SELECT (SELECT COUNT(*) FROM groups) AS groups,
                   (SELECT COUNT(*) FROM channels WHERE type = 'group') AS channels
        `, (error, counts) => error ? reject(error) : resolve(counts)));
    } finally {
        await new Promise((resolve) => db.close(resolve));
    }
}

async function register(request, username) {
    const result = await request("register", {
        data: { username, email: `${username}@example.test`, password: "test-password" }
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.ok(result.cookie);
    return result.cookie;
}

test("group memberships share a hard limit across simultaneous creates and joins", { timeout: 30000 }, async (t) => {
    const { directory, request } = await startFixture(t);
    const member = await register(request, "limit-member");
    const host = await register(request, "limit-host");
    const create = (cookie, name) => request("groups", { cookie, data: { name } });
    const join = (cookie, group) => request("groups/join", { cookie, data: { invite_code: group.invite_code } });

    let owned;
    for (let i = 0; i < 19; i += 1) {
        const result = await create(member, `Membership ${i + 1}`);
        assert.equal(result.status, 200, JSON.stringify(result.body));
        owned = result.body.group;
    }
    const inviteA = (await create(host, "Invite group A")).body.group;
    const inviteB = (await create(host, "Invite group B")).body.group;
    assert.ok(inviteA && inviteB);

    const [created, joinedA, joinedB] = await Promise.all([
        create(member, "Concurrent creation"), join(member, inviteA), join(member, inviteB)
    ]);
    const simultaneous = [created, joinedA, joinedB];
    assert.equal(simultaneous.filter(({ status }) => status === 200).length, 1, JSON.stringify(simultaneous));
    for (const result of simultaneous.filter(({ status }) => status !== 200)) {
        assert.equal(result.status, 409);
        assert.equal(result.body.code, "GROUP_LIMIT_REACHED");
    }

    for (const result of [
        await create(member, "Over the limit"),
        await join(member, joinedA.status === 200 ? inviteB : inviteA)
    ]) {
        assert.equal(result.status, 409);
        assert.equal(result.body.code, "GROUP_LIMIT_REACHED");
    }
    const rejoined = await join(member, owned);
    assert.equal(rejoined.status, 200, JSON.stringify(rejoined.body));
    assert.equal(rejoined.body.group.id, owned.id);
    assert.equal((await request("groups", { cookie: member })).body.groups.length, 20);

    const groups = created.status === 200 ? 22 : 21;
    assert.deepEqual(await readGroupCounts(directory), { groups, channels: groups }, "rejected creations leave no group or channel behind");
});

test("only one simultaneous join claims the fiftieth group membership", { timeout: 30000 }, async (t) => {
    const { directory, request } = await startFixture(t);
    const owner = await register(request, "capacity-owner");
    const firstGuest = await register(request, "capacity-first");
    const secondGuest = await register(request, "capacity-second");
    const created = await request("groups", { cookie: owner, data: { name: "Almost full group" } });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const { id, invite_code } = created.body.group;
    const db = new sqlite.Database(path.join(directory, "omexi.db"));
    try {
        await new Promise((resolve, reject) => db.exec(`
            WITH RECURSIVE seats(number) AS (
                SELECT 1 UNION ALL SELECT number + 1 FROM seats WHERE number < 48
            )
            INSERT INTO users (username, public_username, discriminator, email, password_hash, created_at, updated_at)
            SELECT 'seeded-member-' || number, 'seeded-member-' || number, '0000',
                   'seeded-member-' || number || '@example.test', 'unused', 1, 1
            FROM seats;
            INSERT INTO group_members (group_id, user_id, created_at)
            SELECT ${id}, id, 1 FROM users WHERE username LIKE 'seeded-member-%';
        `, (error) => error ? reject(error) : resolve()));
    } finally {
        await new Promise((resolve) => db.close(resolve));
    }
    const join = (cookie) => request("groups/join", { cookie, data: { invite_code } });
    const attempts = await Promise.all([join(firstGuest), join(secondGuest)]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 400]);
    assert.equal(attempts.find(({ status }) => status === 200).body.group.member_count, 50);
    assert.equal(attempts.find(({ status }) => status === 400).body.error, "Group is full");
    const rejoined = await join(owner);
    assert.equal(rejoined.status, 200);
    assert.equal(rejoined.body.group.member_count, 50);
    assert.equal((await request(`groups/${id}/members`, { cookie: owner })).body.members.length, 50);
});

async function seedGroupsBeforeOwnership(directory) {
    const db = new sqlite.Database(path.join(directory, "omexi.db"));
    try {
        const hash = await argon2.hash("fixture-password");
        await new Promise((resolve, reject) => db.exec(`
            CREATE TABLE users (
                id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL,
                email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, session_version INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE groups (
                id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
                invite_code TEXT, created_at INTEGER NOT NULL
            );
            CREATE TABLE group_members (
                id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(group_id, user_id)
            );
            INSERT INTO groups VALUES
                (1, 'Legacy group', 'legacy-group', 100),
                (2, 'Ambiguous history', 'ambiguous-history', 200),
                (3, 'Missing creator', 'missing-creator', 300);
            INSERT INTO group_members (group_id, user_id, created_at) VALUES
                (1, 1, 100), (1, 2, 101), (2, 1, 200), (2, 2, 200), (3, 2, 301);
        `, (error) => error ? reject(error) : resolve()));
        await new Promise((resolve, reject) => db.run(`
            INSERT INTO users (id, username, email, password_hash, created_at, updated_at) VALUES
                (1, 'legacy-owner', 'legacy-owner@example.test', ?, 1, 1),
                (2, 'legacy-member', 'legacy-member@example.test', ?, 2, 2)
        `, [hash, hash], (error) => error ? reject(error) : resolve()));
    } finally {
        await new Promise((resolve) => db.close(resolve));
    }
}

test("group management belongs to proven legacy creators and new group creators", { timeout: 30000 }, async (t) => {
    const { request } = await startFixture(t, seedGroupsBeforeOwnership);
    const login = async (username) => {
        const result = await request("login", { data: { username, password: "fixture-password" } });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return result.cookie;
    };
    const owner = await login("legacy-owner");
    const member = await login("legacy-member");
    const list = async (cookie) => (await request("groups", { cookie })).body.groups;
    const update = (groupId, cookie, data) => request(`groups/${groupId}`, { cookie, method: "PATCH", data });
    assert.deepEqual(Object.fromEntries((await list(owner)).map((group) => [group.id, group.is_owner])), { 1: true, 2: false });
    assert.deepEqual(Object.fromEntries((await list(member)).map((group) => [group.id, group.is_owner])), { 1: false, 2: false, 3: false });

    assert.equal((await update(1, owner, { description: "Saved by the original owner." })).status, 200);
    assert.equal((await update(1, member, { description: "An unauthorized edit." })).status, 403);
    assert.equal((await update(2, owner, { name: "Cannot claim an ambiguous group" })).status, 403);
    assert.equal((await update(3, member, { name: "Cannot claim a group without provenance" })).status, 403);
    assert.equal((await list(member)).find((group) => group.id === 1).description, "Saved by the original owner.");

    const created = await request("groups", { cookie: member, data: { name: "Member's own group" } });
    assert.equal(created.status, 200);
    assert.equal(created.body.group.is_owner, true);
    const { id, channel_id, invite_code } = created.body.group;
    const joined = await request("groups/join", { cookie: owner, data: { invite_code } });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.group.is_owner, false);
    assert.equal((await update(id, owner, { icon_url: "" })).status, 403, "ownership is specific to the group");
    assert.equal((await update(id, member, { icon_url: "" })).status, 200);
    assert.equal((await request(`groups/${id}/members`, { cookie: owner })).status, 200);
    assert.equal((await request(`channels/${channel_id}/messages`, { cookie: owner, data: { body: "Still able to chat." } })).status, 200);
});

test("server setup migrates existing memberships and finalizes once with its first channel", { timeout: 30000 }, async (t) => {
    const legacyInvite = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    const { request } = await startFixture(t, async (directory) => {
        await seedGroupsBeforeOwnership(directory);
        const db = new sqlite.Database(path.join(directory, "omexi.db"));
        try {
            await new Promise((resolve, reject) => db.exec(`
                CREATE TABLE servers (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
                    owner_user_id INTEGER NOT NULL, invite_code TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL
                );
                CREATE TABLE server_members (
                    server_id INTEGER NOT NULL, user_id INTEGER NOT NULL, joined_at INTEGER NOT NULL,
                    PRIMARY KEY (server_id, user_id)
                );
                CREATE TABLE channels (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL CHECK (type IN ('dm', 'group')),
                    group_id INTEGER REFERENCES groups(id) ON DELETE CASCADE, created_at INTEGER NOT NULL
                );
                CREATE TABLE dm_participants (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL,
                    UNIQUE(channel_id, user_id)
                );
                CREATE TABLE messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, body TEXT NOT NULL, created_at INTEGER NOT NULL
                );
                INSERT INTO servers VALUES (1, 'Existing server', 1, '${legacyInvite}', 1);
                INSERT INTO server_members VALUES (1, 1, 1);
                INSERT INTO channels VALUES (42, 'dm', NULL, 2), (500, 'dm', NULL, 3);
                DELETE FROM channels WHERE id = 500;
                INSERT INTO dm_participants (channel_id, user_id, created_at) VALUES (42, 1, 2), (42, 2, 2);
                INSERT INTO messages (channel_id, user_id, body, created_at) VALUES (42, 2, 'Existing DM history', 3);
            `, (error) => error ? reject(error) : resolve()));
        } finally {
            await new Promise((resolve) => db.close(resolve));
        }
    });
    const ownerResponse = await request("login", { data: { username: "legacy-owner", password: "fixture-password" } });
    assert.equal(ownerResponse.status, 200);
    const cookie = ownerResponse.cookie;
    const guest = await register(request, "server-setup-guest");
    const migrated = (await request("servers", { cookie })).body.servers;
    assert.equal(migrated.length, 1);
    const legacyJoin = await request("servers/join", { cookie: guest, data: { invite_code: legacyInvite.toUpperCase() } });
    assert.equal(legacyJoin.status, 200);
    assert.equal(legacyJoin.body.server.id, migrated[0].id);
    assert.deepEqual(legacyJoin.body.channel, migrated[0].channel);
    assert.equal(migrated[0].channel.name, "general");
    const migratedChannelId = migrated[0].channel.channel_id;
    assert.ok(migratedChannelId > 500, "migration keeps the previous channel ID high-water mark");
    const channels = await request(`servers/${migrated[0].id}/channels`, { cookie });
    assert.deepEqual(channels.body.channels, [migrated[0].channel]);
    const oldHistory = await request("channels/42/messages", { cookie });
    assert.deepEqual(oldHistory.body.messages.map(({ body }) => body), ["Existing DM history"]);
    assert.equal((await request(`channels/${migratedChannelId}/messages`, { cookie, data: { body: "New server message" } })).status, 200);

    const invalid = await request("servers", { cookie, data: { name: "Discarded", channel_name: "###" } });
    assert.equal(invalid.status, 400);
    const data = { name: "Workshop", channel_name: "First room", creation_key: "12345678-1234-1234-1234-123456789abc" };
    const attempts = await Promise.all(Array.from({ length: 2 }, () => request("servers", { cookie, data })));
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 201]);
    const server = attempts[0].body.server;
    assert.deepEqual(attempts[1].body.server, server);
    assert.equal(server.channel.name, "first-room");
    assert.equal((await request("servers", { cookie })).body.servers.length, 2);
    assert.equal((await request(`servers/${server.id}/members`, { cookie: guest })).status, 404);
    const joined = await request("servers/join", { cookie: guest, data: { invite_code: server.invite_code } });
    assert.equal(joined.status, 200);
    assert.deepEqual(joined.body.server.channel, server.channel);
    assert.equal(joined.body.server.invite_code, undefined);
    const members = await request(`servers/${server.id}/members`, { cookie: guest });
    assert.deepEqual(members.body.members.map((member) => member.username), ["legacy-owner", "server-setup-guest"]);

    // A legacy server-wide invite must not silently follow a deleted first channel.
    const legacyChannels = `servers/${migrated[0].id}/channels`;
    const another = await request(legacyChannels, { cookie, data: { name: "News" } });
    assert.equal(another.status, 201);
    const removeFirst = await request(`${legacyChannels}/${migrated[0].channel.id}`, { cookie, method: "DELETE" });
    assert.equal(removeFirst.status, 200);
    assert.equal((await request("servers/join", { cookie: guest, data: { invite_code: legacyInvite } })).status, 404);
    const nextInvite = (await request("servers", { cookie })).body.servers[0].invite_code;
    assert.deepEqual((await request("servers/join", { cookie: guest, data: { invite_code: nextInvite } })).body.channel,
        another.body.channel);
});

test("empty servers survive startup and can receive a new first channel", { timeout: 30000 }, async (t) => {
    const { directory, request } = await startFixture(t);
    const username = "empty-owner";
    const cookie = await register(request, username);
    const data = { name: "Empty", creation_key: "12345678-1234-1234-1234-123456789abc" };
    const { server } = (await request("servers", { cookie, data })).body;
    const endpoint = `servers/${server.id}/channels`;
    const overview = `servers/${server.id}/overview`;
    const settings = { visible: [], background: { pattern: "dots", base: "#FFFFFF", accent: "#115588" } };
    assert.equal((await request(overview, { cookie, method: "PUT", data: settings })).status, 200);
    assert.equal((await request(`${endpoint}/${server.channel.id}`, { method: "DELETE", cookie })).status, 200);
    const retry = await request("servers", { cookie, data });
    assert.equal(retry.status, 200);
    assert.equal(retry.body.server.channel, null);
    assert.equal(retry.body.server.invite_code, undefined);

    const restarted = await startFixture(t, async (copyDirectory) => {
        const db = new sqlite.Database(path.join(directory, "omexi.db"));
        try {
            await new Promise((resolve, reject) => db.run("VACUUM INTO ?", [path.join(copyDirectory, "omexi.db")],
                (error) => error ? reject(error) : resolve()));
        } finally {
            await new Promise((resolve) => db.close(resolve));
        }
    });
    const login = await restarted.request("login", { data: { username, password: "test-password" } });
    const owner = login.cookie;
    const list = () => restarted.request("servers", { cookie: owner }).then(({ body }) => body.servers[0]);
    assert.deepEqual(await list(), retry.body.server);
    assert.deepEqual((await restarted.request(endpoint, { cookie: owner })).body.channels, []);
    const current = (await restarted.request(overview, { cookie: owner })).body;
    assert.deepEqual(current.settings, settings);
    assert.equal(current.stats.channels, 0);
    assert.equal(current.stats.messages, 0);
    const create = (name) => restarted.request(endpoint, { cookie: owner, data: { name } });
    const attempts = await Promise.all([create(" New  Room "), create("new-room")]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
    const next = await list();
    assert.equal(next.channel.name, "new-room");
    assert.notEqual(next.channel.id, server.channel.id);
    assert.notEqual(next.channel.channel_id, server.channel.channel_id);
    assert.notEqual(next.invite_code, server.invite_code);
    const guest = await register(restarted.request, "empty-guest");
    const join = (invite_code) => restarted.request("servers/join", { cookie: guest, data: { invite_code } });
    assert.equal((await join(server.invite_code)).status, 404);
    assert.deepEqual((await join(next.invite_code)).body.channel, next.channel);
    assert.deepEqual((await restarted.request(overview, { cookie: guest })).body, { settings, stats: {} });
});

test("server members may leave and rejoin, and owners may delete servers and their invites", { timeout: 30000 }, async (t) => {
    const { request } = await startFixture(t);
    const [owner, member, visitor] = await Promise.all([
        register(request, "lifecycle-owner"),
        register(request, "lifecycle-member"),
        register(request, "lifecycle-visitor")
    ]);
    const created = await request("servers", { cookie: owner, data: { name: "Workshop" } });
    assert.equal(created.status, 201);
    const server = created.body.server;
    const endpoint = "servers/" + server.id;
    const remove = (endpoint, cookie) => request(endpoint, { method: "DELETE", cookie });
    const join = (cookie) => request("servers/join", { cookie, data: { invite_code: server.invite_code } });

    assert.equal((await join(member)).status, 200);
    assert.equal((await remove(endpoint + "/membership", owner)).status, 403);
    assert.equal((await remove(endpoint, member)).status, 403);
    assert.equal((await remove(endpoint + "/membership", visitor)).status, 404);
    assert.equal((await remove(endpoint, visitor)).status, 404);

    assert.equal((await remove(endpoint + "/membership", member)).status, 200);
    assert.deepEqual((await request("servers", { cookie: member })).body.servers, []);
    assert.equal((await request(endpoint + "/members", { cookie: member })).status, 404);
    assert.deepEqual((await request("servers", { cookie: owner })).body.servers, [server]);
    assert.equal((await join(member)).body.server.id, server.id);

    const [deleted, concurrentJoin] = await Promise.all([remove(endpoint, owner), join(visitor)]);
    assert.equal(deleted.status, 200);
    assert.ok([200, 404].includes(concurrentJoin.status));
    for (const cookie of [owner, member, visitor]) {
        assert.deepEqual((await request("servers", { cookie })).body.servers, []);
    }
    assert.equal((await request(endpoint + "/members", { cookie: member })).status, 404);
    assert.equal((await join(visitor)).status, 404);
});

test("new group invites preserve case and pre-existing hex invites still work", { timeout: 30000 }, async (t) => {
    const { directory, request } = await startFixture(t);
    const owner = await register(request, "group-host");
    const guest = await register(request, "group-guest");
    const create = async (name) => (await request("groups", { cookie: owner, data: { name } })).body.group;
    const [first, second, legacy] = await Promise.all(["First", "Second", "Legacy"].map(create));
    const codes = [first, second, legacy].map((group) => group.invite_code);
    assert.equal(new Set(codes).size, 3);
    for (const code of codes) {
        assert.match(code, /^[A-Za-z0-9]{8}$/);
        assert.doesNotMatch(code, /^[a-f0-9]{8}$/i);
    }
    const db = new sqlite.Database(path.join(directory, "omexi.db"));
    try {
        await new Promise((resolve, reject) => db.exec(`
            UPDATE groups SET invite_code = 'GhXy1234' WHERE id = ${first.id};
            UPDATE groups SET invite_code = 'gHxY1234' WHERE id = ${second.id};
            UPDATE groups SET invite_code = 'deadbeef' WHERE id = ${legacy.id};
        `, (error) => error ? reject(error) : resolve()));
        const join = (invite_code) => request("groups/join", { cookie: guest, data: { invite_code } });
        assert.equal((await join("ghxy1234")).status, 404);
        assert.equal((await join(" GhXy1234 ")).body.group.id, first.id);
        assert.equal((await join("gHxY1234")).body.group.id, second.id);
        assert.equal((await join("DEadBEEF")).body.group.id, legacy.id);
    } finally {
        await new Promise((resolve) => db.close(resolve));
    }
});

test("server channel invites use case-sensitive short codes and open the invited channel", { timeout: 30000 }, async (t) => {
    const { directory, request } = await startFixture(t);
    const [owner, member, visitor] = await Promise.all([
        register(request, "invite-owner"),
        register(request, "invite-member"),
        register(request, "invite-visitor")
    ]);
    const created = await request("servers", { cookie: owner, data: { name: "Invite workshop" } });
    assert.equal(created.status, 201);
    const server = created.body.server;
    const serverEndpoint = `servers/${server.id}`;
    const firstChannel = server.channel;
    const shortCode = /^[A-Za-z0-9]{8}$/;
    assert.match(server.invite_code, shortCode);

    const createInvite = (channelId, cookie) => request(`${serverEndpoint}/channels/${channelId}/invites`, { method: "POST", cookie });
    const join = (cookie, invite_code) => request("servers/join", { cookie, data: { invite_code } });

    assert.equal((await createInvite(firstChannel.id, visitor)).status, 404);
    const firstJoin = await join(member, ` ${server.invite_code} `);
    assert.equal(firstJoin.status, 200);
    assert.deepEqual(firstJoin.body.channel, firstChannel);
    assert.equal((await createInvite(firstChannel.id, member)).status, 403);
    assert.equal((await createInvite(firstChannel.id + 10000, owner)).status, 404);
    const firstInvite = await createInvite(firstChannel.id, owner);
    assert.equal(firstInvite.status, 200);
    assert.equal(firstInvite.body.invite_code, server.invite_code);

    const db = new sqlite.Database(path.join(directory, "omexi.db"));
    db.configure("busyTimeout", 5000);
    const execute = (sql) => new Promise((resolve, reject) => db.exec(sql, (error) => error ? reject(error) : resolve()));
    try {
        // Seed another channel so landing there can be distinguished from the server's first channel.
        await execute(`
            BEGIN IMMEDIATE;
            INSERT INTO server_channels (server_id, name, created_at) VALUES (${server.id}, 'second-room', 2);
            INSERT INTO channels (type, created_at, server_channel_id) VALUES ('server', 2, last_insert_rowid());
            COMMIT;
        `);
        const { body } = await request(`${serverEndpoint}/channels`, { cookie: owner });
        const secondChannel = body.channels.find((channel) => channel.name === "second-room");
        assert.ok(secondChannel);
        const secondInvites = await Promise.all(Array.from({ length: 2 }, () => createInvite(secondChannel.id, owner)));
        for (const invite of secondInvites) {
            assert.equal(invite.status, 200);
            assert.match(invite.body.invite_code, shortCode);
            assert.notEqual(invite.body.invite_code, server.invite_code);
        }
        assert.equal(secondInvites[0].body.invite_code, secondInvites[1].body.invite_code);

        // Both codes have the same lowercase spelling and must resolve separately.
        await execute(`
            UPDATE server_channel_invites SET code = 'AbCd1234' WHERE server_channel_id = ${firstChannel.id};
            UPDATE server_channel_invites SET code = 'aBCd1234' WHERE server_channel_id = ${secondChannel.id};
        `);
        assert.equal((await join(visitor, "aBCd123!")).status, 400);
        assert.equal((await join(visitor, "ABCD1234")).status, 404);
        assert.deepEqual((await request("servers", { cookie: visitor })).body.servers, []);
        const firstResult = await join(visitor, "AbCd1234");
        assert.equal(firstResult.status, 200);
        assert.deepEqual(firstResult.body.channel, firstChannel);
        assert.equal(firstResult.body.server.invite_code, undefined);
        const secondResult = await join(member, "aBCd1234");
        assert.equal(secondResult.status, 200);
        assert.deepEqual(secondResult.body.channel, secondChannel);
        assert.deepEqual(secondResult.body.server.channel, firstChannel);

        assert.equal((await request(serverEndpoint, { method: "DELETE", cookie: owner })).status, 200);
        assert.equal((await join(visitor, "AbCd1234")).status, 404);
        assert.equal((await join(member, "aBCd1234")).status, 404);
    } finally {
        await new Promise((resolve) => db.close(resolve));
    }
});

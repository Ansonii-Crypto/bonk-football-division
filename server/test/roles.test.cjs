const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const express = require("express");

test("group and server roles", { timeout: 30000 }, async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omexi-roles-"));
    const previousDirectory = process.env.OMEXI_DATA_DIR;
    process.env.OMEXI_DATA_DIR = directory;
    const { dataDirectory, db, run, get, init, createGroupForUser } = require("../src/db");
    assert.equal(dataDirectory, directory);
    const { initServers, mountServerRoutes } = require("../src/servers");
    const { initRoles, mountRoleRoutes, permissionsFor, permissionsForChannel, channelPermissionSql } = require("../src/roles");
    let server;
    t.after(async () => {
        if (server) await new Promise((resolve) => server.close(resolve));
        await new Promise((resolve) => db.close(resolve));
        if (previousDirectory === undefined) delete process.env.OMEXI_DATA_DIR;
        else process.env.OMEXI_DATA_DIR = previousDirectory;
        assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });

    // Start with a populated group and server from before the roles migration.
    const owner = 1, member = 2, outsider = 3;
    await init();
    await initServers();
    await run(`
        WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 57)
        INSERT INTO users (username, email, discriminator, password_hash, created_at, updated_at)
        SELECT 'person' || n, n || '@example.test', '1234', 'fixture', 1, 1 FROM seq
    `);
    const { groupId, channelId } = await createGroupForUser({ name: "Group", userId: owner, createdAt: 1 });
    await run("INSERT INTO group_members (group_id, user_id, created_at) VALUES (?, ?, 1)", [groupId, member]);
    await run("INSERT INTO servers (name, owner_user_id, invite_code, created_at) VALUES ('Old', 1, 'legacy', 1)");
    await run("INSERT INTO server_members SELECT 1, id, 1 FROM users WHERE id NOT IN (1, 3)");
    await initRoles();

    const notices = [];
    const app = express();
    app.use(express.json());
    // Test-local session middleware. Route authentication still loads each user from SQLite.
    app.use((req, res, next) => {
        req.session = { userId: Number(req.get("test-member")), sessionVersion: 0 };
        next();
    });
    mountRoleRoutes(app, (event) => notices.push(event));
    mountServerRoutes(app, { notifyServerChange: () => {}, onlineUserIds: () => [] });
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const request = async (endpoint, userId = owner, method = "GET", data) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${endpoint}`, {
            method,
            headers: { "test-member": String(userId), "Content-Type": "application/json" },
            body: JSON.stringify(data)
        });
        const body = await response.json();
        assert.ok(response.status < 500, JSON.stringify(body));
        return { status: response.status, ...body };
    };
    const add = (endpoint, priority, permissions = {}) =>
        request(endpoint, owner, "POST", { name: "Role " + priority, priority, permissions });
    const apply = (endpoint, roles, userId = owner) => request(endpoint, userId, "PATCH", { roles });
    const assign = (endpoint, roleId, userId, assigned = true) =>
        request(`${endpoint}/${roleId}/members/${userId}`, owner, "PUT", { assigned });
    const group = "groups/" + groupId + "/roles";
    const old = "servers/1/roles";
    const everyone = (await request(group)).roles[0];
    const plain = { icon: null, color: null, endColor: null, angle: 90 };

    await t.test("migration and insert triggers give every space exactly one editable, permanent Everyone", async () => {
        assert.equal(everyone.name, "Everyone");
        assert.equal(everyone.priority, 0);
        assert.equal(everyone.member_count, 2);
        assert.equal(everyone.permissions.send_messages, 1);
        assert.deepEqual(everyone.appearance, plain);
        assert.equal((await request(old)).roles[0].permissions.invite, -1);
        const next = await createGroupForUser({ name: "New", userId: owner, createdAt: 2 });
        assert.deepEqual((await request("groups/" + next.groupId + "/roles")).roles.map((r) => r.priority), [0]);
        const path = group + "/" + everyone.id;
        assert.equal((await request(path, owner, "DELETE")).status, 400);
        assert.equal((await request(path, owner, "PATCH", { priority: 2 })).status, 400);
        assert.equal((await request(path, owner, "PATCH", { name: "Changed" })).status, 400);
        assert.equal((await assign(group, everyone.id, member, false)).status, 400);
        assert.equal((await request(path, owner, "PATCH", { permissions: { send_messages: -1, ping: 0 } })).status, 200);
        await initRoles();
        const reloaded = await request(group);
        assert.equal(reloaded.roles.length, 1);
        assert.equal(reloaded.roles[0].permissions.send_messages, -1);
        assert.equal(reloaded.roles[0].permissions.ping, 0);
        assert.equal((await permissionsFor("groups", groupId, member)).send_messages, false);
        assert.equal((await permissionsForChannel(channelId, owner)).send_messages, true);
        assert.deepEqual(await permissionsForChannel(channelId, outsider), {});
    });

    await t.test("owner-only editing rejects foreign roles, invalid decisions, missing members and malformed priorities", async () => {
        for (const [user, status] of [[0, 401], [member, 403], [outsider, 404]]) {
            assert.equal((await request(group, user)).status, status);
            assert.equal((await request(group, user, "POST", { name: "Fake", priority: 50 })).status, status);
            assert.equal((await request(old, user)).status, status);
        }
        for (const bad of [0, -1, 1.5, "1", null, 256]) assert.equal((await add(group, bad)).status, 400);
        for (const bad of [{ ping: "1" }, { ping: 2 }, { ping: true }, { create_channels: 1 }, { admin: 1 }]) {
            assert.equal((await add(group, 1, bad)).status, 400);
        }
        const { role } = await add(group, 255, { read_messages: -1, send_messages: -1 });
        assert.equal(role.permissions.ping, 0);
        assert.equal((await request(old + "/" + role.id, owner, "DELETE")).status, 404);
        assert.equal((await assign(old, role.id, member)).status, 404);
        assert.equal((await assign(group, role.id, outsider)).status, 404);
        assert.equal((await assign(group, role.id, member)).status, 200);
        assert.deepEqual(notices.at(-1), { scope: "groups", id: groupId, userId: member });
    });

    await t.test("upgrading roles without appearances preserves grants and assignments", async () => {
        const before = await request(group);
        await run("ALTER TABLE roles DROP COLUMN appearance");
        await initRoles();
        assert.deepEqual(await request(group), before);
        assert.equal(before.roles[0].member_count, 1);
    });

    await t.test("priority never cancels an earlier grant and SQL writes use the same policy as reads", async () => {
        const path = group + "/" + everyone.id;
        const { role } = await add(group, 1, { send_messages: 1 });
        const writable = async (user) => {
            const guard = channelPermissionSql(["read_messages", "send_messages"]);
            return (await get("SELECT " + guard + " AS allowed", [channelId, user])).allowed === 1;
        };
        assert.equal(await writable(member), false);
        assert.equal(await writable(owner), true);
        assert.equal(await writable(outsider), false);
        await assign(group, role.id, member);
        const access = await permissionsForChannel(channelId, member);
        assert.equal(access.read_messages, true);
        assert.equal(access.send_messages, true);
        assert.equal(access.ping, false);
        assert.equal(await writable(member), true);
        await request(path, owner, "PATCH", { permissions: { ping: 1 } });
        assert.equal((await permissionsForChannel(channelId, member)).ping, true);
        assert.equal((await request(group + "/" + role.id, owner, "PATCH", { priority: 255 })).status, 409);
        await request(group + "/" + role.id, owner, "DELETE");
        assert.equal(await writable(member), false);
        assert.equal((await get("SELECT count(*) AS n FROM role_members WHERE role_id = ?", [role.id])).n, 0);
    });

    await t.test("server grants delegate invites and channel actions, never ownership, then clear on leave", async () => {
        const { server: space } = await request("servers", owner, "POST", { name: "Delegation" });
        const root = "servers/" + space.id, roles = root + "/roles", channels = root + "/channels";
        const invite = channels + "/" + space.channel.id + "/invites";
        const join = () => request("servers/join", member, "POST", { invite_code: space.invite_code });
        assert.equal((await join()).server.invite_code, undefined);
        const { role } = await add(roles, 255, { create_channels: 1, delete_channels: 1, invite: 1 });
        await assign(roles, role.id, member);
        assert.equal((await request(channels, member)).permissions.create_channels, true);
        assert.equal((await request(invite, member, "POST")).invite_code, space.invite_code);
        assert.equal((await request("servers", member)).servers.find((s) => s.id === space.id).invite_code, space.invite_code);
        const created = await request(channels, member, "POST", { name: "Added" });
        assert.equal(created.status, 201);
        assert.equal((await request(channels + "/" + created.channel.id, member, "DELETE")).status, 200);
        assert.equal((await request(root + "/overview", member, "PUT", { visible: [], background: null })).status, 403);
        assert.equal((await request(root, member, "DELETE")).status, 403);
        assert.equal((await request(roles, member)).status, 403);
        assert.equal((await request(root + "/membership", member, "DELETE")).status, 200);
        assert.equal((await join()).server.permissions.create_channels, false);
        assert.equal((await request(invite, member, "POST")).status, 403);
        assert.equal((await request(channels, member, "POST", { name: "Rejected" })).status, 403);
    });

    await t.test("member browsing supports pagination, filtering and assignment removal", async () => {
        const first = await request(old);
        assert.equal(first.roles[0].member_count, 56);
        assert.equal(first.members.length, 50);
        const last = await request(old + "?after=" + first.next_cursor);
        assert.equal(last.members.length, 6);
        assert.equal(last.next_cursor, null);
        const { role } = await add(old, 3);
        await assign(old, role.id, 57);
        await assign(old, role.id, 57);
        const filtered = await request(old + "?role_id=" + role.id + "&q=PERSON57");
        assert.deepEqual(filtered.members.map((m) => m.id), [57]);
        assert.deepEqual(filtered.members[0].role_ids, [role.id]);
        assert.equal(filtered.roles[0].member_count, 1);
        await assign(old, role.id, 57, false);
        assert.equal((await request(old + "?role_id=" + role.id)).members.length, 0);
    });

    await t.test("one save applies new and existing drafts in order, including style and priority swaps", async () => {
        const endpoint = "groups/" + (await createGroupForUser({ name: "Batch", userId: owner, createdAt: 3 })).groupId + "/roles";
        for (const path of [endpoint, old]) {
            const baseline = (await request(path)).roles.find((r) => !r.priority);
            const gradient = { color: "#AC1234", endColor: "#05BC77", angle: 277, icon: "crown" };
            const result = await apply(path, [
                { name: "Builders", priority: 12, permissions: { ping: 1 }, appearance: { ...gradient, color: "#ac1234" } },
                { id: baseline.id, permissions: { ping: -1 }, appearance: { icon: "leaf" } },
                { name: "Artists", priority: 75, appearance: { color: "#003311", angle: 79 } }
            ]);
            assert.equal(result.status, 200);
            const [builders, base, artists] = result.roles;
            assert.deepEqual(result.roles.map((r) => r.priority), [12, 0, 75]);
            assert.deepEqual(builders.appearance, gradient);
            assert.deepEqual(base.appearance, { ...plain, icon: "leaf" });
            assert.equal(base.id, baseline.id);
            assert.equal(base.permissions.ping, -1);
            assert.equal(artists.permissions.ping, 0);
            assert.deepEqual(artists.appearance, { ...plain, color: "#003311" });
            assert.equal((await assign(path, builders.id, owner)).status, 200);
            assert.deepEqual(notices.at(-1).display_role, {
                name: builders.name, priority: 12, appearance: gradient, permissions: { ping: 1 }
            });
            const swapped = await apply(path, [{ id: artists.id, priority: 12 }, { id: builders.id, priority: 75 }]);
            assert.deepEqual(swapped.roles, [{ ...artists, priority: 12 }, { ...builders, priority: 75, member_count: 1 }]);
            assert.equal((await request(path + "?role_id=" + builders.id)).members[0].id, owner);
            const removed = await request(path + "/" + builders.id, owner, "PATCH", { appearance: plain });
            assert.deepEqual(removed.role.appearance, plain);
            assert.equal(removed.role.permissions.ping, 1);
            await initRoles();
            const persisted = (await request(path)).roles;
            assert.deepEqual(persisted.find((r) => r.id === artists.id), swapped.roles[0]);
            assert.deepEqual(persisted.find((r) => r.id === builders.id), removed.role);
        }
    });

    await t.test("reject invalid batches before changing any grants, names, appearances or assignments", async () => {
        const before = await request(old);
        const first = before.roles[0];
        const valid = { id: first.id, name: "Uncommitted", permissions: { send_messages: -1 } };
        const draft = { name: "New", priority: 121 };
        const previousNotices = notices.length;
        for (const appearance of [null, [], { icon: "invalid" }, { color: "transparent" }, { color: "#00112244" },
            { color: "#AABBCC", endColor: "#123456FF" }, { endColor: "#112233" }, { color: "rgb(1,2,3)" },
            { color: "#BBFFCC", alpha: 1 }, { angle: -1 }, { angle: 360 }, { angle: 0.5 }]) {
            assert.equal((await apply(old, [valid, { ...draft, appearance }])).status, 400);
            assert.equal((await request(old + "/" + first.id, owner, "PATCH", { appearance })).status, 400);
        }
        for (const rows of [[], [null], [valid, valid], [valid, { ...draft, id: null }],
            [valid, { ...draft, permissions: { admin: 1 } }], [valid, { id: before.roles.at(-1).id, priority: 121 }],
            Array(257).fill(draft)]) {
            assert.equal((await apply(old, rows)).status, 400);
        }
        assert.equal((await apply(old, [valid, { id: everyone.id }])).status, 404);
        assert.equal((await apply(old, [valid, draft, draft])).status, 409);
        assert.equal((await apply(old, [valid, { ...draft, priority: first.priority }])).status, 409);
        assert.equal((await apply(old, [valid], member)).status, 403);
        assert.equal((await apply(old, [valid], outsider)).status, 404);
        assert.equal(notices.length, previousNotices);
        assert.deepEqual(await request(old), before);
    });

    await t.test("simultaneous duplicate priorities and the 256-role limit are enforced per space", async () => {
        const results = await Promise.all([add(group, 1), add(group, 1)]);
        assert.deepEqual(results.map((row) => row.status).sort(), [201, 409]);
        await run(`
            WITH RECURSIVE seq(n) AS (SELECT 2 UNION ALL SELECT n+1 FROM seq WHERE n < 254)
            INSERT INTO roles (group_id, name, priority, permissions) SELECT ?, 'Role ' || n, n, '{}' FROM seq
        `, [groupId]);
        assert.equal((await request(group)).roles.length, 256);
        assert.equal((await add(group, 254)).status, 409);
        assert.equal((await add(group, 256)).status, 400);
        assert.equal((await add(old, 254)).status, 201);
        const all = (await request(group)).roles;
        const rotate = all.map((role) => ({ id: role.id, priority: role.priority ? role.priority % 255 + 1 : 0 }));
        const swapped = await apply(group, rotate);
        assert.equal(swapped.status, 200);
        assert.deepEqual(swapped.roles.map(({ id, priority }) => ({ id, priority })), rotate);
        assert.equal(swapped.roles[0].member_count, 1);
        assert.deepEqual((await request(group + "?role_id=" + all[0].id)).members[0].role_ids, [all[0].id]);
        assert.ok(!await get("PRAGMA foreign_key_check"));
    });
});

const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const express = require("express");

test("private server member directory", async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "omexi-directory-"));
    const previous = process.env.OMEXI_DATA_DIR;
    process.env.OMEXI_DATA_DIR = directory;
    const { db, run, init, openDmChannel, createGroupForUser } = require("../src/db");
    const { initServers, mountServerRoutes } = require("../src/servers");
    const { initRoles } = require("../src/roles");
    let server;
    t.after(async () => {
        if (server) await new Promise(resolve => server.close(resolve));
        await new Promise(resolve => db.close(resolve));
        if (previous === undefined) delete process.env.OMEXI_DATA_DIR;
        else process.env.OMEXI_DATA_DIR = previous;
        assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });
    await init();
    await initServers();
    await initRoles();
    const start = Date.UTC(2026, 1, 1);
    const day = 86400000;
    await run(`
        WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 90)
        INSERT INTO users (username, email, discriminator, password_hash, created_at, updated_at)
        SELECT 'member' || n, n || '@example.test', '1234', 'fixture', 1, 1 FROM seq
    `);
    await run("UPDATE users SET public_username = 'Iris', display_name = 'Orange Lake' WHERE id = 4");
    await run(`INSERT INTO servers (name, owner_user_id, invite_code, created_at)
        VALUES ('First', 1, 'first', ?), ('Second', 90, 'second', ?)`, [start, start]);
    await run(`INSERT INTO server_members SELECT 1, id, ? + (id % 3) * ? FROM users WHERE id BETWEEN 2 AND 89`, [start, day]);
    await run(`INSERT INTO server_members SELECT 2, id, ? FROM users WHERE id IN (2, 4, 5)`, [start]);
    await run(`INSERT INTO server_channels (server_id, name, created_at)
        VALUES (1, 'first', 1), (1, 'second', 1), (2, 'elsewhere', 1)`);
    await run("INSERT INTO channels (type, created_at, server_channel_id) SELECT 'server', 1, id FROM server_channels");
    const dm = await openDmChannel(4, 5);
    const group = await createGroupForUser({ userId: 4, name: "Other", createdAt: 1 });
    await run(`INSERT INTO messages (user_id, channel_id, body, created_at)
        VALUES (4, 1, 'one', 1), (4, 1, 'two', 2), (4, 2, 'three', 3), (7, 2, 'other member', 4),
               (4, 3, 'other server', 1), (4, ?, 'group', 1), (4, ?, 'direct', 1), (5, ?, 'private', 1)`,
        [group.channelId, dm.channelId, dm.channelId]);
    const addRole = async (serverId, name, priority, permissions = {}) =>
        (await run("INSERT INTO roles (server_id, name, priority, permissions) VALUES (?, ?, ?, ?)",
            [serverId, name, priority, JSON.stringify(permissions)])).lastID;
    const staff = await addRole(1, "Staff", 40, { warn_members: 1 });
    const reviewers = await addRole(1, "Reviewers", 50, { view_mod_log: 1 });
    const helpers = await addRole(1, "Helpers", 1);
    const artists = await addRole(1, "Artists", 2);
    const elsewhere = await addRole(2, "Private elsewhere", 12);
    await run(`INSERT INTO role_members (server_id, role_id, user_id)
        VALUES (1, ?, 2), (1, ?, 3), (1, ?, 4), (1, ?, 4), (1, ?, 7), (2, ?, 4)`,
        [staff, reviewers, helpers, artists, helpers, elsewhere]);

    const app = express();
    app.use((req, res, next) => {
        req.session = { userId: Number(req.get("test-user")), sessionVersion: 0 };
        next();
    });
    mountServerRoutes(app, { isUserOnline: () => false, peerProfileImage: () => null });
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    async function search(params = {}, reader = 1, expected = 200, endpoint = "1/moderation/members") {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/servers/${endpoint}?${new URLSearchParams(params)}`,
            { headers: { "test-user": String(reader) } });
        const body = await response.json();
        assert.equal(response.status, expected, JSON.stringify(body.error));
        if (expected === 200) assert.equal(response.headers.get("cache-control"), "private, no-store");
        return body;
    }

    await t.test("only member moderators and the owner see role or activity details", async () => {
        for (const [reader, status] of [[0, 401], [90, 404], [3, 403], [4, 403]]) {
            await search({ role_id: helpers }, reader, status);
        }
        await search({}, 2, 403, "2/moderation/members");
        for (const reader of [1, 2, 5]) {
            const roster = await search({ q: "4", role_id: helpers, max_messages: 0 }, reader, 200, "1/members");
            assert.equal(roster.members.length, 1);
            assert.equal(roster.roles, undefined);
            for (const field of ["roles", "role_ids", "joined_at", "message_count"]) assert.equal(roster.members[0][field], undefined);
        }
        const result = await search({ q: "4" }, 2);
        assert.deepEqual(result.roles.map(role => role.name), ["Reviewers", "Staff", "Artists", "Helpers", "Everyone"]);
        assert.deepEqual(result.members[0].roles.map(role => role.name), ["Artists", "Helpers"]);
        assert.ok(result.roles.every(role => Object.keys(role).sort().join(",") === "id,name,priority"));
        assert.equal(result.members[0].permissions, undefined);
        await search({ role_id: elsewhere }, 2, 404);
        await run("DELETE FROM role_members WHERE role_id = ?", [staff]);
        await search({}, 2, 403);
        await run("INSERT INTO role_members (server_id, role_id, user_id) VALUES (1, ?, 2)", [staff]);
    });

    await t.test("filters combine names, hidden roles, current join dates and message totals", async () => {
        const filter = { role_id: helpers, joined_from: start + day, joined_before: start + 2 * day,
            min_messages: 3, max_messages: 3 };
        for (const q of ["4", "irIS#1234", "orange lake"]) {
            const result = await search({ ...filter, q });
            assert.equal(result.matched_count, 1);
            assert.equal(result.member_count, 89);
            assert.equal(result.members[0].id, 4);
            assert.equal(result.members[0].message_count, 3);
            assert.equal(result.members[0].joined_at, start + day);
        }
        assert.equal((await search({ joined_before: start + day, q: "4" })).matched_count, 0);
        assert.equal((await search({ max_messages: 0 })).matched_count, 87);
        assert.equal((await search({ max_messages: 0, q: "5" })).members[0].message_count, 0);
        const noRoles = await search({ role_id: 0 });
        assert.equal(noRoles.matched_count, 85);
        assert.ok(noRoles.members.every(member => !member.roles.length));
        assert.equal((await search({ role_id: noRoles.roles.at(-1).id })).matched_count, 89);
        await run("DELETE FROM messages WHERE body = 'two'");
        assert.equal((await search({ q: "4" })).members[0].message_count, 2);
        await run("DELETE FROM server_channels WHERE id = 2");
        assert.equal((await search({ q: "4", min_messages: 1 })).members[0].message_count, 1);
        assert.equal((await search({ q: "7" })).members[0].message_count, 0);
    });

    await t.test("pages use member ID to resolve ties in each sort order", async () => {
        for (const sort of ["messages_asc", "messages_desc", "joined_asc", "joined_desc"]) {
            const rows = [];
            let after = 0;
            do {
                const result = await search({ sort, after });
                assert.equal(result.matched_count, 89);
                assert.ok(result.members.length > 0 && result.members.length <= 40);
                rows.push(...result.members);
                assert.ok(rows.length <= 89);
                after = result.next_cursor;
            } while (after);
            const key = sort.startsWith("joined") ? "joined_at" : "message_count";
            const direction = sort.endsWith("asc") ? 1 : -1;
            assert.equal(new Set(rows.map(row => row.id)).size, 89);
            assert.deepEqual(rows, [...rows].sort((a, b) => direction * (a[key] - b[key] || a.id - b.id)));
        }
    });

    await t.test("reject malformed ranges, cursors and sort orders", async () => {
        for (const params of [{ min_messages: 5, max_messages: 4 }, { min_messages: -1 }, { role_id: "1.3" },
            { joined_from: start, joined_before: start }, { joined_before: "none" }, { sort: "__proto__" },
            { after: "bad" }, { sort: "joined_desc", after: "messages_desc:0:7" }]) await search(params, 1, 400);
    });
});

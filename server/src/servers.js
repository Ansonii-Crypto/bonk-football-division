const { randomBytes } = require("node:crypto");
const { all, get, run } = require("./db");
const { requireAuth } = require("./auth");

const initServers = async () => {
    await run(`
        CREATE TABLE IF NOT EXISTS servers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            invite_code TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL
        );
    `);
    await run(`
        CREATE TABLE IF NOT EXISTS server_members (
            server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            joined_at INTEGER NOT NULL,
            PRIMARY KEY (server_id, user_id)
        );
    `);
    await run("CREATE INDEX IF NOT EXISTS idx_server_members_user_id ON server_members(user_id, server_id);");
    await run("CREATE INDEX IF NOT EXISTS idx_servers_owner_user_id ON servers(owner_user_id);");
    // Creating a server and adding its owner must succeed or fail together.
    await run(`
        CREATE TRIGGER IF NOT EXISTS add_server_owner_to_members
        AFTER INSERT ON servers
        BEGIN
            INSERT INTO server_members (server_id, user_id, joined_at)
            VALUES (NEW.id, NEW.owner_user_id, NEW.created_at);
        END;
    `);
};

function toServer(row, userId) {
    const isOwner = row.owner_user_id === userId;
    return { id: row.id, name: row.name, is_owner: isOwner, ...(isOwner && { invite_code: row.invite_code }) };
}

function mountServerRoutes(app) {
    app.get("/api/servers", requireAuth, async (req, res) => {
        const servers = await all(`
            SELECT servers.id, servers.name, servers.owner_user_id, servers.invite_code
            FROM server_members
            JOIN servers ON servers.id = server_members.server_id
            WHERE server_members.user_id = ?
            ORDER BY servers.id;
        `, [req.user.id]);
        res.json({ servers: servers.map((server) => toServer(server, req.user.id)) });
    });

    app.post("/api/servers", requireAuth, async (req, res) => {
        const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
        if (!name || name.length > 64) {
            return res.status(400).json({ error: "Enter a server name between 1 and 64 characters." });
        }
        const inviteCode = randomBytes(16).toString("hex");
        const { lastID } = await run(
            "INSERT INTO servers (name, owner_user_id, invite_code, created_at) VALUES (?, ?, ?, ?)",
            [name, req.user.id, inviteCode, Date.now()]
        );
        return res.status(201).json({ server: { id: lastID, name, is_owner: true, invite_code: inviteCode } });
    });

    app.post("/api/servers/join", requireAuth, async (req, res) => {
        const inviteCode = typeof req.body?.invite_code === "string" ? req.body.invite_code.trim().toLowerCase() : "";
        if (!/^[a-f0-9]{32}$/.test(inviteCode)) {
            return res.status(400).json({ error: "Enter a valid server invite code." });
        }
        const server = await get("SELECT id, name, owner_user_id, invite_code FROM servers WHERE invite_code = ?", [inviteCode]);
        if (!server) {
            return res.status(404).json({ error: "No server matches that invite code." });
        }
        await run(`
            INSERT INTO server_members (server_id, user_id, joined_at)
            VALUES (?, ?, ?)
            ON CONFLICT(server_id, user_id) DO NOTHING;
        `, [server.id, req.user.id, Date.now()]);
        return res.json({ server: toServer(server, req.user.id) });
    });
}

module.exports = { initServers, mountServerRoutes };

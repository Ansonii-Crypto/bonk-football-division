const { randomBytes } = require("node:crypto");
const { all, get, run, withWriteTransaction } = require("./db");
const { requireAuth } = require("./auth");
const { isValidProfileImage } = require("./validate");

const defaultChannelName = "general";
const membersPageSize = 40;
const iconDataPrefix = "data:image/png;base64,";
const maxIconBytes = 256 * 1024;

const initServers = async () => {
    await run(`
        CREATE TABLE IF NOT EXISTS servers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            invite_code TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL,
            icon BLOB,
            creation_key TEXT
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
    const columns = await all("PRAGMA table_info(servers)");
    if (!columns.some((column) => column.name === "icon")) await run("ALTER TABLE servers ADD COLUMN icon BLOB");
    if (!columns.some((column) => column.name === "creation_key")) await run("ALTER TABLE servers ADD COLUMN creation_key TEXT");
    await run("CREATE UNIQUE INDEX IF NOT EXISTS idx_servers_creation_key ON servers(owner_user_id, creation_key);");
    await run(`
        CREATE TABLE IF NOT EXISTS server_channels (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            UNIQUE(server_id, name)
        );
    `);
    // Creating a server and adding its owner must succeed or fail together.
    await run(`
        CREATE TRIGGER IF NOT EXISTS add_server_owner_to_members
        AFTER INSERT ON servers
        BEGIN
            INSERT INTO server_members (server_id, user_id, joined_at)
            VALUES (NEW.id, NEW.owner_user_id, NEW.created_at);
        END;
    `);
    await run(`
        INSERT OR IGNORE INTO server_channels (server_id, name, created_at)
        SELECT id, ?, created_at FROM servers
        WHERE NOT EXISTS (SELECT 1 FROM server_channels WHERE server_id = servers.id);
    `, [defaultChannelName]);
};

const serverFields = `
    servers.id, servers.name, servers.owner_user_id, servers.invite_code,
    servers.icon IS NOT NULL AS has_icon, channel.id AS channel_id, channel.name AS channel_name
`;
const firstChannel = `
    LEFT JOIN server_channels AS channel ON channel.id = (
        SELECT id FROM server_channels WHERE server_id = servers.id ORDER BY id LIMIT 1
    )
`;

function toServer(row, userId) {
    const isOwner = row.owner_user_id === userId;
    return {
        id: row.id,
        name: row.name,
        icon_url: row.has_icon ? "/api/servers/" + row.id + "/icon" : "",
        channel: { id: row.channel_id, name: row.channel_name },
        is_owner: isOwner,
        ...(isOwner && { invite_code: row.invite_code })
    };
}

function readIcon(value) {
    if (value == null || value === "") return null;
    if (typeof value !== "string" || !value.startsWith(iconDataPrefix) ||
        value.length > iconDataPrefix.length + Math.ceil(maxIconBytes / 3) * 4) return undefined;
    const encoded = value.slice(iconDataPrefix.length);
    const icon = Buffer.from(encoded, "base64");
    if (icon.length > maxIconBytes || icon.toString("base64") !== encoded || !isValidProfileImage("image/png", icon)) {
        return undefined;
    }
    const width = icon.readUInt32BE(16);
    return width > 0 && width <= 256 && icon.readUInt32BE(20) === width ? icon : undefined;
}

function mountServerRoutes(app) {
    app.get("/api/servers", requireAuth, async (req, res) => {
        const servers = await all(`
            SELECT ${serverFields}
            FROM server_members
            JOIN servers ON servers.id = server_members.server_id
            ${firstChannel}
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
        const rawChannel = req.body?.channel_name ?? defaultChannelName;
        const channel = typeof rawChannel === "string" ? rawChannel.trim().toLowerCase().replace(/\s+/g, "-") : "";
        if (channel.length > 48 || !/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(channel)) {
            return res.status(400).json({ error: "Use letters, numbers, spaces or hyphens in the channel name." });
        }
        const icon = readIcon(req.body?.icon);
        if (icon === undefined) return res.status(400).json({ error: "The server icon could not be saved." });
        const creationKey = req.body?.creation_key ?? null;
        if (creationKey !== null && (typeof creationKey !== "string" || !/^[a-f0-9-]{36}$/.test(creationKey))) {
            return res.status(400).json({ error: "The server setup session is invalid." });
        }
        const inviteCode = randomBytes(16).toString("hex");
        const createdAt = Date.now();
        const result = await withWriteTransaction(async (write) => {
            const server = await write(`
                INSERT INTO servers (name, owner_user_id, invite_code, created_at, icon, creation_key)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(owner_user_id, creation_key) DO NOTHING;
            `, [name, req.user.id, inviteCode, createdAt, icon, creationKey]);
            if (server.changes) {
                await write("INSERT INTO server_channels (server_id, name, created_at) VALUES (?, ?, ?)",
                    [server.lastID, channel, createdAt]);
            }
            return server;
        });
        const server = await get(`
            SELECT ${serverFields} FROM servers ${firstChannel}
            WHERE servers.owner_user_id = ? AND (servers.id = ? OR servers.creation_key = ?);
        `, [req.user.id, result.changes ? result.lastID : null, creationKey]);
        return res.status(result.changes ? 201 : 200).json({ server: toServer(server, req.user.id) });
    });

    app.post("/api/servers/join", requireAuth, async (req, res) => {
        const inviteCode = typeof req.body?.invite_code === "string" ? req.body.invite_code.trim().toLowerCase() : "";
        if (!/^[a-f0-9]{32}$/.test(inviteCode)) {
            return res.status(400).json({ error: "Enter a valid server invite code." });
        }
        const server = await get(`
            SELECT ${serverFields} FROM servers ${firstChannel} WHERE servers.invite_code = ?;
        `, [inviteCode]);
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

    app.get("/api/servers/:id/icon", requireAuth, async (req, res) => {
        const server = await get(`
            SELECT servers.icon FROM servers
            JOIN server_members ON server_members.server_id = servers.id
            WHERE servers.id = ? AND server_members.user_id = ?;
        `, [req.params.id, req.user.id]);
        if (!server?.icon) return res.status(404).end();
        return res.type("png").set("Cache-Control", "private, no-cache").send(server.icon);
    });

    app.get("/api/servers/:id/members", requireAuth, async (req, res) => {
        const after = Number(req.query.after ?? 0);
        if (!Number.isSafeInteger(after) || after < 0) return res.status(400).json({ error: "Invalid member cursor." });
        const membership = await get("SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ?",
            [req.params.id, req.user.id]);
        if (!membership) return res.status(404).json({ error: "Server not found." });
        const rows = await all(`
            SELECT users.id, COALESCE(NULLIF(users.public_username, ''), users.username) AS username,
                   users.display_name, users.discriminator, users.status_text
            FROM server_members
            JOIN users ON users.id = server_members.user_id
            WHERE server_members.server_id = ? AND server_members.user_id > ?
            ORDER BY server_members.user_id LIMIT ?;
        `, [req.params.id, after, membersPageSize + 1]);
        const members = rows.slice(0, membersPageSize);
        return res.json({ members, next_cursor: rows.length > membersPageSize ? members.at(-1).id : null });
    });
}

module.exports = { initServers, mountServerRoutes };

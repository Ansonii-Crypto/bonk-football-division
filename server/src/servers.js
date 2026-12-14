const { randomInt } = require("node:crypto");
const { all, get, run, withWriteTransaction, migrateServerChatChannels } = require("./db");
const { requireAuth } = require("./auth");
const { isValidProfileImage, readProfileSurfaces } = require("./validate");

const defaultChannelName = "general";
const membersPageSize = 40;
const iconDataPrefix = "data:image/png;base64,";
const maxIconBytes = 256 * 1024;
const inviteAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const shortInvitePattern = /^[A-Za-z0-9]{8}$/;
const legacyInvitePattern = /^[A-Fa-f0-9]{32}$/;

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
    await run(`
        CREATE TABLE IF NOT EXISTS server_channel_invites (
            server_channel_id INTEGER PRIMARY KEY REFERENCES server_channels(id) ON DELETE CASCADE,
            code TEXT NOT NULL UNIQUE COLLATE BINARY
                CHECK (length(code) = 8 AND code NOT GLOB '*[^A-Za-z0-9]*')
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
    await migrateServerChatChannels();
    await run(`
        INSERT INTO channels (type, created_at, server_channel_id)
        SELECT 'server', created_at, id FROM server_channels
        WHERE NOT EXISTS (SELECT 1 FROM channels WHERE server_channel_id = server_channels.id)
    `);
};

const serverFields = `
    servers.id, servers.name, servers.owner_user_id, servers.invite_code,
    servers.icon IS NOT NULL AS has_icon,
    channel.id AS server_channel_id, channel.name AS channel_name, chat.id AS channel_id
`;
const firstChannel = `
    LEFT JOIN server_channels AS channel ON channel.id = (
        SELECT id FROM server_channels WHERE server_id = servers.id ORDER BY id LIMIT 1
    )
    LEFT JOIN channels AS chat ON chat.server_channel_id = channel.id
`;

async function allocateInviteCode(read) {
    let code;
    do {
        code = Array.from({ length: 8 }, () => inviteAlphabet[randomInt(inviteAlphabet.length)]).join("");
    } while (await read("SELECT 1 FROM server_channel_invites WHERE code = ?", [code]));
    return code;
}

function saveChannelInvite(write, channelId, code) {
    return write("INSERT INTO server_channel_invites (server_channel_id, code) VALUES (?, ?)", [channelId, code]);
}

function findInvitedChannel(read, code) {
    if (shortInvitePattern.test(code)) {
        return read(`
            SELECT channel.server_id, channel.id, channel.name, chat.id AS channel_id
            FROM server_channel_invites AS invite
            JOIN server_channels AS channel ON channel.id = invite.server_channel_id
            JOIN channels AS chat ON chat.server_channel_id = channel.id
            WHERE invite.code = ?;
        `, [code]);
    }
    return read(`
        SELECT servers.id AS server_id, channel.id, channel.name, chat.id AS channel_id
        FROM servers ${firstChannel}
        WHERE servers.invite_code = ?;
    `, [code.toLowerCase()]);
}

function toServer(row, userId) {
    const isOwner = row.owner_user_id === userId;
    return {
        id: row.id,
        name: row.name,
        icon_url: row.has_icon ? "/api/servers/" + row.id + "/icon" : "",
        channel: { id: row.server_channel_id, name: row.channel_name, channel_id: row.channel_id },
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

function readServerMembership(read, serverId, userId) {
    return read(`
        SELECT servers.owner_user_id, server_members.user_id AS member_id
        FROM servers
        LEFT JOIN server_members ON server_members.server_id = servers.id AND server_members.user_id = ?
        WHERE servers.id = ?;
    `, [userId, serverId]);
}

async function readServerChatIds(read, serverId) {
    const row = await read(`
        SELECT json_group_array(channels.id) AS ids
        FROM channels
        JOIN server_channels ON server_channels.id = channels.server_channel_id
        WHERE server_channels.server_id = ?;
    `, [serverId]);
    return JSON.parse(row.ids);
}

function mountServerRoutes(app, { notifyServerRemoval, peerProfileImage, isUserOnline }) {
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
        const createdAt = Date.now();
        const result = await withWriteTransaction(async (write, read) => {
            const inviteCode = await allocateInviteCode(read);
            const server = await write(`
                INSERT INTO servers (name, owner_user_id, invite_code, created_at, icon, creation_key)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(owner_user_id, creation_key) DO NOTHING;
            `, [name, req.user.id, inviteCode, createdAt, icon, creationKey]);
            if (server.changes) {
                const { lastID } = await write("INSERT INTO server_channels (server_id, name, created_at) VALUES (?, ?, ?)",
                    [server.lastID, channel, createdAt]);
                await write("INSERT INTO channels (type, created_at, server_channel_id) VALUES ('server', ?, ?)",
                    [createdAt, lastID]);
                await saveChannelInvite(write, lastID, inviteCode);
            }
            const row = await read(`
                SELECT ${serverFields} FROM servers ${firstChannel}
                WHERE servers.owner_user_id = ? AND (servers.id = ? OR servers.creation_key = ?);
            `, [req.user.id, server.changes ? server.lastID : null, creationKey]);
            return { server: row, created: Boolean(server.changes) };
        });
        return res.status(result.created ? 201 : 200).json({ server: toServer(result.server, req.user.id) });
    });

    app.post("/api/servers/join", requireAuth, async (req, res) => {
        const inviteCode = typeof req.body?.invite_code === "string" ? req.body.invite_code.trim() : "";
        if (!shortInvitePattern.test(inviteCode) && !legacyInvitePattern.test(inviteCode)) {
            return res.status(400).json({ error: "Enter a valid server invite code." });
        }
        const joined = await withWriteTransaction(async (write, read) => {
            const invited = await findInvitedChannel(read, inviteCode);
            if (!invited) return null;
            await write(`
                INSERT INTO server_members (server_id, user_id, joined_at)
                VALUES (?, ?, ?)
                ON CONFLICT(server_id, user_id) DO NOTHING;
            `, [invited.server_id, req.user.id, Date.now()]);
            const server = await read(`
                SELECT ${serverFields} FROM servers ${firstChannel} WHERE servers.id = ?;
            `, [invited.server_id]);
            return { server, channel: { id: invited.id, name: invited.name, channel_id: invited.channel_id } };
        });
        if (!joined) {
            return res.status(404).json({ error: "No server matches that invite code." });
        }
        return res.json({ server: toServer(joined.server, req.user.id), channel: joined.channel });
    });

    app.delete("/api/servers/:id/membership", requireAuth, async (req, res) => {
        const serverId = Number(req.params.id);
        if (!Number.isSafeInteger(serverId) || serverId < 1) return res.status(404).json({ error: "Server not found." });
        const userId = req.user.id;
        const result = await withWriteTransaction(async (write, read) => {
            const membership = await readServerMembership(read, serverId, userId);
            if (!membership?.member_id) return { status: 404, error: "Server not found." };
            if (membership.owner_user_id === userId) return { status: 403, error: "The server owner cannot leave the server." };
            const channelIds = await readServerChatIds(read, serverId);
            await write("DELETE FROM server_members WHERE server_id = ? AND user_id = ?", [serverId, userId]);
            return { channelIds };
        });
        if (result.error) return res.status(result.status).json({ error: result.error });
        notifyServerRemoval?.({ serverId, userIds: [userId], channelIds: result.channelIds });
        return res.json({ ok: true });
    });

    app.delete("/api/servers/:id", requireAuth, async (req, res) => {
        const serverId = Number(req.params.id);
        if (!Number.isSafeInteger(serverId) || serverId < 1) return res.status(404).json({ error: "Server not found." });
        const userId = req.user.id;
        const result = await withWriteTransaction(async (write, read) => {
            const membership = await readServerMembership(read, serverId, userId);
            if (membership?.owner_user_id !== userId) {
                return membership?.member_id
                    ? { status: 403, error: "Only the owner can delete the server." }
                    : { status: 404, error: "Server not found." };
            }
            const channelIds = await readServerChatIds(read, serverId);
            const members = await read("SELECT json_group_array(user_id) AS ids FROM server_members WHERE server_id = ?", [serverId]);
            const userIds = [...new Set([userId, ...JSON.parse(members.ids)])];
            // Early databases could have a membership table without a foreign key.
            await write("DELETE FROM server_members WHERE server_id = ?", [serverId]);
            await write("DELETE FROM servers WHERE id = ?", [serverId]);
            return { channelIds, userIds };
        });
        if (result.error) return res.status(result.status).json({ error: result.error });
        notifyServerRemoval?.({ serverId, ...result });
        return res.json({ ok: true });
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

    app.get("/api/servers/:id/channels", requireAuth, async (req, res) => {
        const channels = await all(`
            SELECT server_channels.id, server_channels.name, channels.id AS channel_id
            FROM server_members
            JOIN server_channels ON server_channels.server_id = server_members.server_id
            JOIN channels ON channels.server_channel_id = server_channels.id
            WHERE server_members.server_id = ? AND server_members.user_id = ?
            ORDER BY server_channels.id
        `, [req.params.id, req.user.id]);
        if (!channels.length) return res.status(404).json({ error: "Server not found." });
        return res.json({ channels });
    });

    app.post("/api/servers/:serverId/channels/:channelId/invites", requireAuth, async (req, res) => {
        const serverId = Number(req.params.serverId);
        const channelId = Number(req.params.channelId);
        if (!Number.isSafeInteger(serverId) || serverId < 1 || !Number.isSafeInteger(channelId) || channelId < 1) {
            return res.status(404).json({ error: "Channel not found." });
        }
        const result = await withWriteTransaction(async (write, read) => {
            const channel = await read(`
                SELECT servers.owner_user_id, invite.code
                FROM server_channels AS channel
                JOIN servers ON servers.id = channel.server_id
                JOIN server_members AS member ON member.server_id = servers.id AND member.user_id = ?
                LEFT JOIN server_channel_invites AS invite ON invite.server_channel_id = channel.id
                WHERE channel.server_id = ? AND channel.id = ?;
            `, [req.user.id, serverId, channelId]);
            if (!channel) return { status: 404, error: "Channel not found." };
            if (channel.owner_user_id !== req.user.id) return { status: 403, error: "Only the server owner can invite people." };
            if (channel.code) return { code: channel.code };
            const code = await allocateInviteCode(read);
            await saveChannelInvite(write, channelId, code);
            return { code };
        });
        if (result.error) return res.status(result.status).json({ error: result.error });
        return res.json({ invite_code: result.code });
    });

    app.get("/api/servers/:id/members", requireAuth, async (req, res) => {
        const after = Number(req.query.after ?? 0);
        if (!Number.isSafeInteger(after) || after < 0) return res.status(400).json({ error: "Invalid member cursor." });
        const membership = await get(`
            SELECT (SELECT COUNT(*) FROM server_members AS roster WHERE roster.server_id = membership.server_id) AS member_count
            FROM server_members AS membership
            WHERE membership.server_id = ? AND membership.user_id = ?;
        `, [req.params.id, req.user.id]);
        if (!membership) return res.status(404).json({ error: "Server not found." });
        const rows = await all(`
            SELECT users.id, COALESCE(NULLIF(users.public_username, ''), users.username) AS username,
                   users.display_name, users.discriminator, users.status_text, users.profile_surfaces,
                   avatar.revision AS avatar_revision, avatar.content_type AS avatar_type, avatar.crop_json AS avatar_crop_json
            FROM server_members
            JOIN users ON users.id = server_members.user_id
            LEFT JOIN user_profile_images avatar ON avatar.user_id = users.id AND avatar.kind = 'avatar'
            WHERE server_members.server_id = ? AND server_members.user_id > ?
            ORDER BY server_members.user_id LIMIT ?;
        `, [req.params.id, after, membersPageSize + 1]);
        const members = rows.slice(0, membersPageSize).map(({ avatar_revision, avatar_type, avatar_crop_json, profile_surfaces, ...member }) => ({
            ...member,
            is_online: member.id === req.user.id || isUserOnline(member.id),
            profile_surfaces: readProfileSurfaces(profile_surfaces, { peer: true }),
            media: {
                avatar: peerProfileImage(member.id, "avatar", {
                    revision: avatar_revision, content_type: avatar_type, crop_json: avatar_crop_json
                })
            }
        }));
        return res.json({ members, member_count: membership.member_count, next_cursor: rows.length > membersPageSize ? members.at(-1).id : null });
    });
}

module.exports = { initServers, mountServerRoutes };
